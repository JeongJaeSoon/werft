import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render, fireEvent } = await setupDom();
const { Button } = await import("./button.tsx");
const { DialogFooter } = await import("./dialog.tsx");
const { FormActions } = await import("../patterns/form-actions.tsx");

/** Two clicks of a double click; how many of them arrived. */
function pressTwice(button: HTMLElement): number {
  let pressed = 0;
  const count = () => {
    pressed += 1;
  };
  document.addEventListener("click", count);
  fireEvent.click(button, { detail: 1 });
  fireEvent.click(button, { detail: 2 });
  document.removeEventListener("click", count);
  return pressed;
}

/** Whether a repeat of a held Enter is still allowed to click. */
const repeats = (button: HTMLElement): boolean =>
  fireEvent.keyDown(button, { key: "Enter", repeat: true });

describe("Button", () => {
  test("a busy one keeps its label's room and the focus, is read by what it does and takes no press", () => {
    let pressed = 0;
    const draw = (busy: string | false) => (
      <Button
        type="button"
        busy={busy}
        disabled={busy !== false}
        onClick={() => {
          pressed += 1;
        }}
      >
        Save
      </Button>
    );
    const view = render(draw(false));
    const button = view.getByRole("button", { name: "Save" });
    button.focus();
    view.rerender(draw("Saving…"));
    expect(view.getByRole("button", { name: "Saving…" }) === button).toBe(true);
    expect(button.querySelector(".contents")?.textContent).toBe("Save");
    expect(button.querySelector('[data-slot="busy"]')).not.toBeNull();
    expect(document.activeElement === button).toBe(true);
    expect([
      button.matches(":disabled"),
      button.getAttribute("aria-disabled"),
    ]).toEqual([false, "true"]);
    fireEvent.click(button);
    expect(pressed).toBe(0);
    view.rerender(draw(false));
    fireEvent.click(button);
    expect(pressed).toBe(1);
  });

  test("once는 두 번 누름의 둘째 클릭과 누르고 있는 Enter를 버린다", () => {
    const view = render(
      <Button type="button" once={true}>
        승인
      </Button>,
    );
    const button = view.getByRole("button");
    expect(pressTwice(button)).toBe(1);
    expect(repeats(button)).toBe(false);
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
    // A key press counts no clicks in a row, so each one counts.
    expect(fireEvent.click(button, { detail: 0 })).toBe(true);
  });

  test("그 밖의 단추는 연달아 누르는 대로 받는다", () => {
    const view = render(<Button type="button">펼치기</Button>);
    const button = view.getByRole("button");
    expect(pressTwice(button)).toBe(2);
    expect(repeats(button)).toBe(true);
  });

  test("폼을 보내는 단추는 표시 없이도 한 번만 보낸다", () => {
    let submitted = 0;
    const view = render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitted += 1;
        }}
      >
        <Button type="submit">저장</Button>
      </form>,
    );
    const button = view.getByRole("button");
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    expect(submitted).toBe(1);
    expect(repeats(button)).toBe(false);
  });

  for (const [name, Box] of [
    ["DialogFooter", DialogFooter],
    ["FormActions", FormActions],
  ] as const) {
    test(`${name} 안의 단추는 표시 없이도 둘째 클릭을 버린다`, () => {
      const view = render(
        <Box>
          <Button type="button">확인</Button>
        </Box>,
      );
      const button = view.getByRole("button");
      expect(pressTwice(button)).toBe(1);
      expect(repeats(button)).toBe(false);
    });
  }
});
