import { describe, expect, test } from "bun:test";
import { useState } from "react";

import { setupDom, setupUser, setViewport } from "../test-support/dom.ts";

const { render, waitFor, act } = await setupDom({ width: 800, height: 900 });
// Radix decides at import time whether a DOM exists; see test-support/dom.ts.
const { DetailLayout, DetailPanel, DetailPanelRoot, DetailPanelTrigger } =
  await import("./detail-panel.tsx");

function Panel({
  beside,
  onOpenChange,
}: {
  beside?: "list" | "chat";
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DetailPanelRoot onOpenChange={onOpenChange}>
      <button type="button">바깥 버튼</button>
      <DetailPanelTrigger>상세 보기</DetailPanelTrigger>
      <DetailLayout beside={beside}>
        <p>목록</p>
        <DetailPanel label="세션 상세" closeLabel="닫기">
          <button type="button">이름 바꾸기</button>
          <button type="button">세션 끝내기</button>
        </DetailPanel>
      </DetailLayout>
    </DetailPanelRoot>
  );
}

/** A screen that opens the sheet from a picked row, with no trigger. */
function RowPicked() {
  const [open, setOpen] = useState(false);
  return (
    <DetailPanelRoot open={open} onOpenChange={setOpen}>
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

async function openSheet(onOpenChange?: (open: boolean) => void) {
  const user = await setupUser();
  const view = render(<Panel onOpenChange={onOpenChange} />);
  await user.click(view.getByText("상세 보기"));
  await waitFor(() => {
    expect(sheetOf(view.baseElement)).not.toBeNull();
  });
  return { user, view, sheet: sheetOf(view.baseElement) as HTMLElement };
}

describe("DetailLayout", () => {
  test("목록 옆 패널 칸은 420 토큰, 대화 옆은 28% 토큰이다", () => {
    const list = render(<Panel />).container.querySelector(
      "[data-slot='detail-layout']",
    );
    const chat = render(<Panel beside="chat" />).container.querySelector(
      "[data-beside='chat']",
    );
    expect(list?.getAttribute("data-beside")).toBe("list");
    expect(list?.className).toContain(
      "lg:grid-cols-[minmax(0,1fr)_var(--werft-layout-detail-panel-width)]",
    );
    expect(chat?.className).toContain(
      "lg:grid-cols-[minmax(0,1fr)_var(--werft-layout-chat-panel-width)]",
    );
  });
});

describe("DetailPanel", () => {
  test("1024 이상에서만 보이는 이름 붙은 패널이고, 여닫는 단추는 그 아래에서만 보인다", () => {
    const { container, getByText } = render(<Panel />);
    const panel = container.querySelector("aside");
    expect(panel?.getAttribute("aria-label")).toBe("세션 상세");
    expect(panel?.className.split(" ")).toContain("hidden");
    expect(panel?.className.split(" ")).toContain("lg:block");
    expect(getByText("상세 보기").className.split(" ")).toContain("lg:hidden");
    expect(panel?.textContent).toBe("이름 바꾸기세션 끝내기");
  });

  test("단추로 연 시트는 이름 붙은 modal이고, 내용은 한 벌만 있다", async () => {
    const { view, sheet } = await openSheet();
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    const titleId = sheet.getAttribute("aria-labelledby");
    expect(document.getElementById(titleId ?? "")?.textContent).toBe(
      "세션 상세",
    );
    expect(view.getAllByText("이름 바꾸기")).toHaveLength(1);
    expect(sheet.contains(view.getByText("이름 바꾸기"))).toBe(true);
    expect(
      view.getByRole("button", { name: "닫기" }).closest("[data-slot='sheet']"),
    ).toBe(sheet);
  });

  test("초점이 시트 밖으로 새지 않는다", async () => {
    const { user, view, sheet } = await openSheet();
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
    const { user, view } = await openSheet();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(document.activeElement).toBe(view.getByText("상세 보기"));
    expect(view.getByText("상세 보기").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  test("열려 있는 동안 배경 스크롤을 잠그고, 닫으면 푼다", async () => {
    const { user, view } = await openSheet();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    await user.click(view.getByRole("button", { name: "닫기" }));
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
  });

  test("단추 없이 줄에서 연 시트는 닫으면 그 줄로 초점을 돌려준다", async () => {
    const user = await setupUser();
    const view = render(<RowPicked />);
    const row = view.getByText("결제 오류 재현");
    await user.click(row);
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).not.toBeNull();
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(sheetOf(view.baseElement)).toBeNull();
    });
    expect(document.activeElement).toBe(row);
  });

  test("시트가 열린 채 1024 이상으로 넓어지면 닫히고 내용은 패널로 돌아간다", async () => {
    const changes: boolean[] = [];
    const { view } = await openSheet((next) => changes.push(next));
    expect(view.container.querySelector("aside")?.textContent).toBe("");
    try {
      act(() => {
        setViewport({ width: 1440, height: 900 });
      });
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
    } finally {
      setViewport({ width: 800, height: 900 });
    }
  });

  test("1024 이상에서 줄을 고르면 시트 없이 패널만 바뀌고, 닫힘을 알리지 않는다", async () => {
    const changes: boolean[] = [];
    function WidePick() {
      const [open, setOpen] = useState(false);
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
    setViewport({ width: 1440, height: 900 });
    try {
      const user = await setupUser();
      const view = render(<WidePick />);
      await user.click(view.getByText("결제 오류 재현"));
      expect(sheetOf(view.baseElement)).toBeNull();
      expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
      expect(view.container.querySelector("aside")?.textContent).toBe("내용");
      expect(changes).toEqual([]);
    } finally {
      setViewport({ width: 800, height: 900 });
    }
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
});
