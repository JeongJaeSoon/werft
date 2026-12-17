import { afterAll, describe, expect, test } from "bun:test";
import { useState } from "react";

import { setupDom, setupUser, setViewport } from "../test-support/dom.ts";

const { render, waitFor, act } = await setupDom({ width: 800, height: 900 });
// Radix decides at import time whether a DOM exists; see test-support/dom.ts.
const { DetailLayout, DetailPanel, DetailPanelRoot, DetailPanelTrigger } =
  await import("./detail-panel.tsx");

/*
 * happy-dom lays nothing out, so a list's layout never has a width. The
 * frames are measured by hand: every ResizeObserver here hears resizeFrames.
 */
type Observed = { callback: ResizeObserverCallback };
const observers = new Set<Observed>();
class FakeResizeObserver {
  readonly observed: Observed;
  constructor(callback: ResizeObserverCallback) {
    this.observed = { callback };
  }
  observe() {
    observers.add(this.observed);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this.observed);
  }
}
const realResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver =
  FakeResizeObserver as unknown as typeof ResizeObserver;
afterAll(() => {
  globalThis.ResizeObserver = realResizeObserver;
});

function resizeFrames(width: number) {
  act(() => {
    for (const { callback } of observers) {
      callback(
        [{ contentRect: { width } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    }
  });
}

/** happy-dom tells media query listeners a tick after the viewport moves. */
async function resizeViewport(width: number) {
  await act(async () => {
    setViewport({ width, height: 900 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function atViewport(width: number, run: () => Promise<void>) {
  await resizeViewport(width);
  try {
    await run();
  } finally {
    await resizeViewport(800);
  }
}

function Chat({
  onOpenChange,
}: {
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  return (
    <DetailPanelRoot onOpenChange={onOpenChange}>
      <button type="button">바깥 버튼</button>
      <DetailPanelTrigger>옆 칸 열기</DetailPanelTrigger>
      <DetailLayout beside="chat">
        <p>대화</p>
        <DetailPanel label="세션 정보" closeLabel="닫기">
          <button type="button">이름 바꾸기</button>
          <button type="button">세션 끝내기</button>
        </DetailPanel>
      </DetailLayout>
    </DetailPanelRoot>
  );
}

/** A list screen: a picked row opens the sheet, there is no trigger. */
function List({
  changes = [],
  initiallyOpen = false,
}: {
  changes?: boolean[];
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <DetailPanelRoot
      open={open}
      onOpenChange={(next) => {
        changes.push(next);
        setOpen(next);
      }}
    >
      <DetailLayout>
        <button type="button" onClick={() => setOpen(true)}>
          결제 오류 재현
        </button>
        <DetailPanel label="세션 상세" closeLabel="닫기">
          <p>내용</p>
        </DetailPanel>
      </DetailLayout>
    </DetailPanelRoot>
  );
}

function sheetOf(base: HTMLElement): HTMLElement | null {
  return base.querySelector("[data-slot='sheet']");
}

async function openChatSheet(onOpenChange?: (open: boolean) => void) {
  const user = await setupUser();
  const view = render(<Chat onOpenChange={onOpenChange} />);
  await user.click(view.getByText("옆 칸 열기"));
  await waitFor(() => {
    expect(sheetOf(view.baseElement)).not.toBeNull();
  });
  return { user, view, sheet: sheetOf(view.baseElement) as HTMLElement };
}

async function openListSheet(frameWidth: number, changes: boolean[] = []) {
  const user = await setupUser();
  const view = render(<List changes={changes} />);
  resizeFrames(frameWidth);
  const row = view.getByText("결제 오류 재현");
  await user.click(row);
  return { user, view, row };
}

describe("DetailLayout", () => {
  test("목록 옆은 틀 폭 1120부터 420 칸, 대화 옆은 화면 1024부터 28% 칸이다", () => {
    const list = render(<List />).container.querySelector(
      "[data-beside='list']",
    );
    const chat = render(<Chat />).container.querySelector(
      "[data-beside='chat']",
    );
    expect(list?.className).toBe("@container");
    expect(list?.firstElementChild?.className).toContain(
      "@min-[70rem]:grid-cols-[minmax(0,1fr)_var(--werft-layout-detail-panel-width)]",
    );
    expect(chat?.firstElementChild?.className).toContain(
      "lg:grid-cols-[minmax(0,1fr)_var(--werft-layout-chat-panel-width)]",
    );
    const classes = (root: Element | null | undefined) =>
      root?.querySelector("aside")?.className.split(" ") ?? [];
    expect(classes(list)).toContain("@min-[70rem]:block");
    expect(classes(chat)).toContain("lg:block");
    expect(classes(list)).toContain("hidden");
    expect(classes(chat)).toContain("hidden");
  });
});

describe("DetailPanel beside a conversation", () => {
  test("이름 붙은 패널이고, 여닫는 단추는 1024 아래에서만 보인다", () => {
    const { container, getByText } = render(<Chat />);
    const panel = container.querySelector("aside");
    expect(panel?.getAttribute("aria-label")).toBe("세션 정보");
    expect(panel?.textContent).toBe("이름 바꾸기세션 끝내기");
    expect(getByText("옆 칸 열기").className.split(" ")).toContain("lg:hidden");
  });

  test("768~1023에서는 오른쪽 서랍으로 열리는 이름 붙은 modal이고, 내용은 한 벌만 있다", async () => {
    const { view, sheet } = await openChatSheet();
    expect(sheet.getAttribute("data-side")).toBe("right");
    // The drawer leaves the page undimmed, as the tablet design draws it.
    expect(
      view.baseElement
        .querySelector("[data-slot='dialog-overlay']")
        ?.className.split(" "),
    ).toContain("bg-transparent");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    const title = document.getElementById(
      sheet.getAttribute("aria-labelledby") ?? "",
    );
    expect(title?.textContent).toBe("세션 정보");
    // The panel's own tabs head it; the title only names the dialog.
    expect(title?.className.split(" ")).toContain("sr-only");
    expect(view.getAllByText("이름 바꾸기")).toHaveLength(1);
    expect(sheet.contains(view.getByText("이름 바꾸기"))).toBe(true);
  });

  test("767 이하에서는 바닥 시트로 열린다", async () => {
    await atViewport(390, async () => {
      const { sheet } = await openChatSheet();
      expect(sheet.getAttribute("data-side")).toBe("bottom");
    });
  });

  test("초점이 시트 밖으로 새지 않는다", async () => {
    const { user, view, sheet } = await openChatSheet();
    await waitFor(() => {
      expect(sheet.contains(document.activeElement)).toBe(true);
    });
    // Three buttons in the sheet: two laps, and 바깥 버튼 never gets focus.
    for (let index = 0; index < 6; index += 1) {
      await user.tab();
      expect(sheet.contains(document.activeElement)).toBe(true);
    }
    // Tab wraps even in a non-modal Radix dialog; only a trap pulls back
    // focus that something outside takes.
    act(() => {
      view.getByText("바깥 버튼").focus();
    });
    expect(sheet.contains(document.activeElement)).toBe(true);
  });

  test("Esc로 닫으면 연 단추로 초점이 돌아온다", async () => {
    const { user, view } = await openChatSheet();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(document.activeElement).toBe(view.getByText("옆 칸 열기"));
    expect(view.getByText("옆 칸 열기").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  test("열려 있는 동안 배경 스크롤을 잠그고, 닫으면 푼다", async () => {
    const { user, view } = await openChatSheet();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    await user.click(view.getByRole("button", { name: "닫기" }));
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
  });

  test("시트가 열린 채 1024 이상으로 넓어지면 닫히고 내용은 패널로 돌아간다", async () => {
    const changes: boolean[] = [];
    const { view } = await openChatSheet((next) => changes.push(next));
    expect(view.container.querySelector("aside")?.textContent).toBe("");
    await atViewport(1440, async () => {
      await waitFor(() => {
        expect(sheetOf(view.baseElement)).toBeNull();
      });
      expect(view.container.querySelector("aside")?.textContent).toBe(
        "이름 바꾸기세션 끝내기",
      );
      // Closed, not only hidden: narrowing again must not bring it back.
      // happy-dom does not deliver the narrowing back to React, so this is
      // read from what the screen is told.
      await waitFor(() => {
        expect(changes).toEqual([true, false]);
      });
    });
  });
});

describe("DetailPanel beside a list", () => {
  test("틀이 1120보다 좁으면 줄이 바닥 시트를 열고, 닫으면 그 줄로 초점이 돌아온다", async () => {
    // A 1440 screen whose frame the sidebar and margins leave under 1120.
    await atViewport(1440, async () => {
      const { user, view, row } = await openListSheet(1119);
      await waitFor(() => {
        expect(sheetOf(view.baseElement)).not.toBeNull();
      });
      const sheet = sheetOf(view.baseElement) as HTMLElement;
      expect(sheet.getAttribute("data-side")).toBe("bottom");
      const title = document.getElementById(
        sheet.getAttribute("aria-labelledby") ?? "",
      );
      expect(title?.textContent).toBe("세션 상세");
      expect(title?.className).not.toContain("sr-only");
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(sheetOf(view.baseElement)).toBeNull();
      });
      expect(document.activeElement).toBe(row);
    });
  });

  test("틀이 1120 이상이면 줄을 골라도 시트 없이 패널만 바뀌고, 나중에 좁아져도 시트가 뜨지 않는다", async () => {
    const changes: boolean[] = [];
    const { view } = await openListSheet(1120, changes);
    expect(sheetOf(view.baseElement)).toBeNull();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(view.container.querySelector("aside")?.textContent).toBe("내용");
    // The ask is dropped at once; the screen keeps its picked row apart.
    expect(changes).toEqual([false]);
    resizeFrames(900);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(sheetOf(view.baseElement)).toBeNull();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
  });

  test("열린 채로 그려져도 틀을 재기 전에는 시트를 띄우지 않는다", async () => {
    const changes: boolean[] = [];
    const wide = render(<List changes={changes} initiallyOpen={true} />);
    expect(sheetOf(wide.baseElement)).toBeNull();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    resizeFrames(1200);
    expect(sheetOf(wide.baseElement)).toBeNull();
    expect(changes).toEqual([false]);
    wide.unmount();

    const narrow = render(<List initiallyOpen={true} />);
    resizeFrames(900);
    await waitFor(() => {
      expect(sheetOf(narrow.baseElement)).not.toBeNull();
    });
  });

  test("틀 1120은 70rem이라 루트 글자가 20px이면 1400부터 칸이 된다", async () => {
    const root = document.documentElement;
    root.style.fontSize = "20px";
    try {
      const { view } = await openListSheet(1399);
      await waitFor(() => {
        expect(sheetOf(view.baseElement)).not.toBeNull();
      });
    } finally {
      root.style.fontSize = "";
    }
  });

  test("시트가 열린 채 틀이 1120 이상으로 넓어지면 닫힌다", async () => {
    const changes: boolean[] = [];
    const { view } = await openListSheet(900, changes);
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).not.toBeNull();
    });
    resizeFrames(1200);
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(changes).toEqual([false]);
    expect(view.container.querySelector("aside")?.textContent).toBe("내용");
  });
});

test("DetailPanelRoot 없이 쓰면 바로 알린다", () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    expect(() =>
      render(
        <DetailPanel label="세션 상세" closeLabel="닫기">
          내용
        </DetailPanel>,
      ),
    ).toThrow("DetailPanel needs a DetailPanelRoot around it");
  } finally {
    console.error = quiet;
  }
});
