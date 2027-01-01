import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { appHarness } from "../test-support/render-app.tsx";

const { render, screen, act } = await appHarness();
const { ToastProvider, useNotify } = await import("./toast.tsx");

let notify: ReturnType<typeof useNotify>;
function Catch() {
  notify = useNotify();
  return null;
}

const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const leaving = () =>
  document.querySelector("[data-toast-box]")?.hasAttribute("data-leaving") ??
  true;

describe("a notice with a button", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("shows longer than one without, and waits while its button has the focus", async () => {
    render(
      <ToastProvider dismissLabel="닫기">
        <Catch />
      </ToastProvider>,
    );
    act(() => void notify("저장했습니다."));
    await pass(4_100);
    expect(leaving()).toBe(true);
    await pass(1_000);

    act(
      () =>
        void notify(<button type="button">되돌리기</button>, { press: true }),
    );
    await pass(9_000);
    expect(leaving()).toBe(false);
    screen.getByText("되돌리기").focus();
    await pass(10_000);
    expect(leaving()).toBe(false);
    screen.getByText("되돌리기").blur();
    await pass(4_100);
    expect(leaving()).toBe(true);
  });
});
