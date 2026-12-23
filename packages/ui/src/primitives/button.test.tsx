import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render, fireEvent } = await setupDom();
const { Button } = await import("./button.tsx");

describe("Button", () => {
  test("두 번 누름의 둘째 클릭은 누름도, 폼 제출도 하지 않는다", () => {
    let pressed = 0;
    let submitted = 0;
    const view = render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitted += 1;
        }}
      >
        <Button
          type="button"
          onClick={() => {
            pressed += 1;
          }}
        >
          확인
        </Button>
        <Button type="submit">저장</Button>
      </form>,
    );
    for (const name of ["확인", "저장"]) {
      const button = view.getByRole("button", { name });
      fireEvent.click(button, { detail: 1 });
      fireEvent.click(button, { detail: 2 });
    }
    expect([pressed, submitted]).toEqual([1, 1]);
    // A key press counts no clicks in a row, so each one counts.
    fireEvent.click(view.getByRole("button", { name: "확인" }), { detail: 0 });
    expect(pressed).toBe(2);
  });

  test("연달아 누르려는 단추는 누를 때마다 받는다", () => {
    let pressed = 0;
    const view = render(
      <Button
        repeatable={true}
        onClick={() => {
          pressed += 1;
        }}
      >
        다음
      </Button>,
    );
    const button = view.getByRole("button", { name: "다음" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    expect(pressed).toBe(2);
  });
});
