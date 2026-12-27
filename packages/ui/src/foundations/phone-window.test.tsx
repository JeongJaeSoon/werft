import { afterEach, describe, expect, mock, test } from "bun:test";
import { useState } from "react";

import { resizeViewport, setupDom, setupUser } from "../test-support/dom.ts";

const { act, fireEvent, render, waitFor } = await setupDom({ width: 390 });
const { Button } = await import("../primitives/button.tsx");
const { Dialog, DialogContent, DialogHeader, DialogTitle } = await import(
  "../primitives/dialog.tsx"
);
const { Sheet, SheetContent } = await import("../primitives/sheet.tsx");
const { WindowHistoryContext } = await import("./phone-window.ts");

const now = performance.now.bind(performance);
afterEach(async () => {
  performance.now = now;
  await resizeViewport(390);
});
/** The presses a window that has been open a while hears. */
const later = (ms: number) => {
  performance.now = () => now() + ms;
};

function Rename({ onClose = () => {} }: { readonly onClose?: () => void }) {
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>이름 바꾸기</DialogTitle>
        <input aria-label="이름" />
        <input type="checkbox" aria-label="알리기" />
      </DialogContent>
    </Dialog>
  );
}

function Remove({ onRemove }: { readonly onRemove: () => void }) {
  return (
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>삭제할까요?</DialogTitle>
        <Button variant="destructive" onClick={onRemove}>
          삭제
        </Button>
      </DialogContent>
    </Dialog>
  );
}

const windowIn = (element: HTMLElement) =>
  element.querySelector<HTMLElement>("[data-phone-window]");
/** Radix starts to listen a tick after a window opens, and answers one after the click. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function pressOutside(element: HTMLElement) {
  const outside = element.querySelector(
    "[data-slot=dialog-overlay]",
  ) as Element;
  await tick();
  fireEvent.pointerDown(outside);
  fireEvent.click(outside);
  await tick();
}

describe("a window on a phone", () => {
  test("rises from the bottom unless it only shows something", () => {
    const { baseElement, rerender } = render(<Rename />);
    expect(windowIn(baseElement)?.dataset.phoneWindow).toBe("sheet");
    expect(baseElement.querySelector("[data-slot=window-back]")).toBeNull();
    rerender(
      <Dialog open>
        <DialogContent
          phone="page"
          backLabel="뒤로"
          aria-describedby={undefined}
        >
          <DialogTitle>대화 자세히</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(windowIn(baseElement)?.dataset.phoneWindow).toBe("page");
    expect(
      baseElement
        .querySelector("[data-slot=window-back] button")
        ?.getAttribute("aria-label"),
    ).toBe("뒤로");
  });

  test("a page has its title beside the way back and nowhere else; what rises over it keeps its own", async () => {
    const { baseElement } = render(
      <Dialog open>
        <DialogContent
          phone="page"
          backLabel="뒤로"
          aria-describedby={undefined}
        >
          <DialogHeader>
            <DialogTitle>저장소</DialogTitle>
          </DialogHeader>
          <Dialog open>
            <DialogContent closeLabel="닫기" aria-describedby={undefined}>
              <DialogTitle>브랜치</DialogTitle>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>,
    );
    const titles = () =>
      [...baseElement.querySelectorAll("h2")].map((title) => [
        title.textContent,
        title.closest("[data-slot=window-back]") !== null,
      ]);
    expect(titles()).toEqual([
      ["저장소", true],
      ["브랜치", false],
    ]);
    const named = baseElement.querySelector("[data-phone-window=page]");
    expect(
      document.getElementById(named?.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("저장소");
    const closes = () =>
      baseElement.querySelectorAll("[data-slot=window-close]").length;
    expect(closes()).toBe(1);
    // happy-dom tells of leaving a width only after it told of being in it.
    await resizeViewport(389);
    await resizeViewport(1280);
    expect(titles()).toEqual([
      ["저장소", false],
      ["브랜치", false],
    ]);
    expect(closes()).toBe(0);
  });

  test("does not take the focus into a field, which would raise the keyboard", () => {
    const { baseElement } = render(<Rename />);
    expect(document.activeElement).toBe(windowIn(baseElement));
  });

  test("nor lets a form put it there as the window opens; a press or a later step may", () => {
    const { baseElement, getByLabelText } = render(<Rename />);
    const field = getByLabelText("이름");
    act(() => field.focus());
    expect(document.activeElement).toBe(windowIn(baseElement));
    fireEvent.pointerDown(field);
    act(() => field.focus());
    expect(document.activeElement).toBe(field);
  });

  test("closes on a press outside until something is typed in it", async () => {
    const close = mock(() => {});
    const { baseElement, getByLabelText } = render(<Rename onClose={close} />);
    await pressOutside(baseElement);
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.input(getByLabelText("이름"), { target: { value: "새 이름" } });
    await pressOutside(baseElement);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("with a button that cannot be undone, hears no press for 0.3 s and does not stand on it", () => {
    const remove = mock(() => {});
    const { baseElement, getByRole } = render(<Remove onRemove={remove} />);
    expect(document.activeElement).toBe(windowIn(baseElement));
    const button = getByRole("button", { name: "삭제" });
    fireEvent.click(button);
    expect(remove).not.toHaveBeenCalled();
    later(301);
    fireEvent.click(button);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test("without one it hears the first press", () => {
    const save = mock(() => {});
    const { getByRole } = render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>저장할까요?</DialogTitle>
          <Button onClick={save}>저장</Button>
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(getByRole("button", { name: "저장" }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("covers the one it was opened from, which comes back when it closes", async () => {
    function Two() {
      const [second, setSecond] = useState(true);
      return (
        <>
          <Sheet open>
            <SheetContent title="저장소" closeLabel="닫기">
              <p>목록</p>
            </SheetContent>
          </Sheet>
          <Sheet open={second} onOpenChange={setSecond}>
            <SheetContent title="브랜치" closeLabel="브랜치 닫기">
              <p>브랜치 목록</p>
            </SheetContent>
          </Sheet>
        </>
      );
    }
    const { baseElement } = render(<Two />);
    const covered = () =>
      [...baseElement.querySelectorAll<HTMLElement>("[data-phone-window]")].map(
        (window) => window.hasAttribute("data-covered"),
      );
    expect(covered()).toEqual([true, false]);
    fireEvent.click(
      baseElement.querySelector("[aria-label='브랜치 닫기']") as Element,
    );
    await waitFor(() => expect(covered()).toEqual([false]));
  });

  test("asks for a step of the history only when it is a sheet", () => {
    let steps = 0;
    const history = () => {
      steps += 1;
      return () => {};
    };
    const { unmount } = render(
      <WindowHistoryContext.Provider value={history}>
        <Sheet open>
          <SheetContent title="세션 정보" closeLabel="뒤로" phone="page">
            <p>내용</p>
          </SheetContent>
        </Sheet>
      </WindowHistoryContext.Provider>,
    );
    expect(steps).toBe(0);
    unmount();
    render(
      <WindowHistoryContext.Provider value={history}>
        <Rename />
      </WindowHistoryContext.Provider>,
    );
    expect(steps).toBe(1);
  });
});

test("on a wider screen a window opens as it did: focus in the field, presses heard at once", async () => {
  await resizeViewport(820);
  const user = await setupUser();
  const remove = mock(() => {});
  const close = mock(() => {});
  const { baseElement, getByLabelText, unmount } = render(
    <Rename onClose={close} />,
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(getByLabelText("이름")),
  );
  await user.type(getByLabelText("이름"), "새");
  await pressOutside(baseElement);
  expect(close).toHaveBeenCalledTimes(1);
  unmount();
  const second = render(<Remove onRemove={remove} />);
  fireEvent.click(second.getByRole("button", { name: "삭제" }));
  expect(remove).toHaveBeenCalledTimes(1);
});
