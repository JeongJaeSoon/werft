import { expect, mock, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { Pagination } = await import("./pagination.tsx");

const messages = { label: "페이지 이동", previous: "이전", next: "다음" };

test("몇 번째 줄인지와 이전·다음만 있고, 쪽 번호는 없다", () => {
  const { getByRole, getAllByRole, getByText } = render(
    <Pagination
      range="242개 가운데 13–24"
      onPrevious={() => {}}
      onNext={() => {}}
      messages={messages}
    />,
  );
  expect(getAllByRole("button").map((b) => b.textContent)).toEqual([
    "이전",
    "다음",
  ]);
  expect(getByRole("navigation", { name: "페이지 이동" })).toBeTruthy();
  expect(getByText("242개 가운데 13–24").getAttribute("aria-live")).toBe(
    "polite",
  );
});

test("끝에서는 눌러도 가지 않고, 키보드가 머물도록 단추는 남는다", () => {
  const onNext = mock(() => {});
  const onPrevious = mock(() => {});
  const { getByRole, rerender } = render(
    <Pagination onNext={onNext} messages={messages} />,
  );
  const previous = getByRole("button", { name: "이전" });
  const next = getByRole("button", { name: "다음" });
  expect(previous.getAttribute("aria-disabled")).toBe("true");
  expect(next.getAttribute("aria-disabled")).toBeNull();
  previous.click();
  next.click();
  expect(onNext).toHaveBeenCalledTimes(1);

  next.focus();
  rerender(<Pagination onPrevious={onPrevious} messages={messages} />);
  expect(document.activeElement === next).toBe(true);
  expect(next.getAttribute("aria-disabled")).toBe("true");
  expect(next.hasAttribute("disabled")).toBe(false);
  next.click();
  previous.click();
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(onPrevious).toHaveBeenCalledTimes(1);
});
